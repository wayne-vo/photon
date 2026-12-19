import { SMTPServer } from "smtp-server";
new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS"], onAuth: (a, s, cb) => cb(null, { user: a.username }), onData: (s, _, cb) => { s.resume(); s.on("end", cb); } }).listen(1025);
console.log("smtp");
