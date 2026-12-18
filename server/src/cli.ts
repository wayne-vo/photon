/**
 * Emergency commands, run inside the container:
 *   docker exec -it photon node server/dist/cli.js reset-2fa <username>
 *   docker exec -it photon node server/dist/cli.js reset-password <username>
 *   docker exec -it photon node server/dist/cli.js list-users
 */
import crypto from "node:crypto";
import { db } from "./db.js";
import { hashPassword } from "./crypto.js";
import { disableTwoFactor } from "./twofactor.js";

const [command, username] = process.argv.slice(2);

function usage(): never {
  console.log("Usage:\n  node server/dist/cli.js reset-2fa <username>\n  node server/dist/cli.js reset-password <username>\n  node server/dist/cli.js list-users");
  process.exit(1);
}

if (command === "list-users") {
  for (const u of db.prepare("SELECT username, display_name, role, disabled FROM users ORDER BY created_at").all() as { username: string; display_name: string; role: string; disabled: number }[])
    console.log(`${u.username}\t${u.display_name}\t${u.role}${u.disabled ? "\t(disabled)" : ""}`);
  process.exit(0);
}
if (!["reset-2fa", "reset-password"].includes(command) || !username) usage();

const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(username) as { id: string; username: string } | undefined;
if (!user) {
  console.error(`No user named "${username}". Known users: node server/dist/cli.js list-users`);
  process.exit(2);
}

if (command === "reset-2fa") {
  disableTwoFactor(user.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  console.log(`Two-factor authentication for "${user.username}" was turned off. Sign in with the password and set it up again.`);
} else {
  // A temporary password, shown once. Change it after signing in (Settings → Security).
  const temp = crypto.randomBytes(9).toString("base64url");
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(await hashPassword(temp), Date.now(), user.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  console.log(`New temporary password for "${user.username}": ${temp}\nSign in with it and change it under Settings → Security.`);
}
