import hoodiecrow from "hoodiecrow-imap";
import { build } from "./mails.mjs";
const d = await build();
const box = (user, msgs, seen) => hoodiecrow({
  plugins: ["IDLE", "UIDPLUS", "MOVE", "SPECIAL-USE", "LITERALPLUS", "ENABLE", "CONDSTORE", "ID", "NAMESPACE", "UNSELECT"],
  users: { [user]: { password: "pw" } },
  storage: { INBOX: { messages: msgs.map((raw, i) => ({ raw, flags: seen.includes(i) ? ["\\Seen"] : [] })) }, "": { separator: "/", folders: { Sent: { "special-use": "\\Sent", messages: [] }, Trash: { "special-use": "\\Trash", messages: [] }, Drafts: { "special-use": "\\Drafts", messages: [] }, Archive: { "special-use": "\\Archive", messages: [] }, Projects: { messages: [] } } } },
});
box("alex", d.personal, [2, 4, 5, 6, 7]).listen(2143);
box("work", d.work, [3]).listen(2144);
box("throwaway", d.throwaway, [1]).listen(2145);
console.log("demo imap up");
