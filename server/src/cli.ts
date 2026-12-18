/**
 * Emergency commands, run inside the container:
 *   docker exec -it photon node server/dist/cli.js reset-2fa <username>
 */
import { db } from "./db.js";
import { disableTwoFactor } from "./twofactor.js";

const [command, username] = process.argv.slice(2);

function usage(): never {
  console.log("Usage: node server/dist/cli.js reset-2fa <username>");
  process.exit(1);
}

if (command !== "reset-2fa" || !username) usage();

const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(username) as
  | { id: string; username: string }
  | undefined;
if (!user) {
  console.error(`No user named "${username}".`);
  process.exit(2);
}
disableTwoFactor(user.id);
db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
console.log(`Two-factor authentication for "${user.username}" was turned off. Sign in with the password and set it up again.`);
