import { createContext, useContext } from "react";
import type { Locale } from "./api";
import { mailDe, mailEn } from "./i18n-mail";
import { extraDe, extraEn } from "./i18n-extra";
import { aiDe, aiEn } from "./i18n-ai";
import { servicesDe, servicesEn } from "./i18n-services";
import { remoteDe, remoteEn } from "./i18n-remote";

const de = {
  ...mailDe,
  ...extraDe,
  ...aiDe,
  ...servicesDe,
  ...remoteDe,
  "app.name": "Photon",
  "app.tagline": "Alle Postfächer an einem Ort.",

  "nav.mail": "Mail",
  "viewer.zoomIn": "Vergrößern",
  "viewer.zoomOut": "Verkleinern",
  "viewer.zoomReset": "Auf Seitenbreite zurücksetzen",
  "nav.more": "Mehr",
  "nav.settings": "Einstellungen",
  "nav.logout": "Abmelden",

  "common.save": "Speichern",
  "common.saved": "Gespeichert",
  "common.cancel": "Abbrechen",
  "common.close": "Schließen",
  "common.delete": "Löschen",
  "common.edit": "Bearbeiten",
  "common.back": "Zurück",
  "common.loading": "Lädt …",
  "common.optional": "optional",
  "common.retry": "Erneut versuchen",
  "common.done": "Fertig",
  "common.open": "Öffnen",
  "common.connect": "Verbinden",
  "common.disconnect": "Trennen",
  "common.check": "Prüfen",
  "common.test": "Verbindung testen",
  "common.enabled": "Aktiv",
  "common.disabled": "Aus",
  "common.yes": "Ja",
  "common.no": "Nein",
  "common.or": "oder",


  "setup.title": "Willkommen bei Photon",
  "setup.subtitle": "Lege das erste Konto an. Es wird automatisch Administrator.",
  "setup.submit": "Konto anlegen",

  "login.title": "Anmelden",
  "login.subtitle": "Melde dich mit deinem Photon-Konto an.",
  "login.submit": "Anmelden",

  "login.codeTitle": "Bestätigungscode",
  "login.codeSubtitle": "Gib den 6-stelligen Code aus deiner Authenticator-App ein.",
  "login.recoveryTitle": "Wiederherstellungscode",
  "login.recoverySubtitle": "Gib einen deiner Wiederherstellungscodes ein. Jeder Code funktioniert nur einmal.",
  "login.code": "Code",
  "login.useRecovery": "Kein Zugriff auf die App? Wiederherstellungscode verwenden",
  "login.useApp": "Code aus der Authenticator-App verwenden",
  "login.back": "Zurück zur Anmeldung",
  "login.verify": "Bestätigen",
  "login.recoveryUsed": "Wiederherstellungscode verwendet. Erzeuge unter Einstellungen → Sicherheit bei Gelegenheit neue Codes.",

  "twofa.title": "Zwei-Faktor-Anmeldung",
  "twofa.off": "Aus",
  "twofa.on": "Aktiv",
  "twofa.intro": "Zusätzlich zum Passwort wird bei der Anmeldung ein Code aus einer Authenticator-App abgefragt, z. B. Vaultwarden/Bitwarden, Apple Passwörter, 2FAS oder Google Authenticator.",
  "twofa.recommend": "Empfohlen: Ohne zweiten Faktor reicht dein Passwort, um an alle Dateien, Dokumente und Fotos zu kommen.",
  "twofa.setup": "Einrichten",
  "twofa.step1": "Bestätige dein Passwort, um zu beginnen.",
  "twofa.step2": "Scanne den QR-Code mit deiner Authenticator-App und gib danach den angezeigten Code ein.",
  "twofa.manual": "Kein Scannen möglich? Diesen Schlüssel eintragen:",
  "twofa.openApp": "In Authenticator-App öffnen",
  "twofa.continue": "Weiter",
  "twofa.activate": "Aktivieren",
  "twofa.codesTitle": "Wiederherstellungscodes",
  "twofa.codesIntro": "Bewahre diese Codes sicher auf, z. B. in Vaultwarden. Jeder Code ersetzt einmal den App-Code, falls du dein Handy verlierst. Sie werden nur jetzt angezeigt.",
  "twofa.copy": "Kopieren",
  "twofa.copied": "Kopiert",
  "twofa.download": "Als Datei sichern",
  "twofa.done": "Ich habe die Codes gesichert",
  "twofa.enabled": "Zwei-Faktor-Anmeldung ist aktiv. Andere Geräte wurden abgemeldet.",
  "twofa.codesLeft": "{n} von 10 Wiederherstellungscodes übrig",
  "twofa.newCodes": "Neue Wiederherstellungscodes",
  "twofa.disable": "Deaktivieren",
  "twofa.disableHint": "Bestätige mit Passwort und einem Code aus der App (oder einem Wiederherstellungscode).",
  "twofa.newCodesHint": "Die alten Codes werden dabei ungültig.",
  "twofa.disabled": "Zwei-Faktor-Anmeldung wurde deaktiviert.",
  "twofa.adminReset": "Zwei-Faktor zurücksetzen",
  "twofa.adminResetConfirm": "Zwei-Faktor-Anmeldung von {name} zurücksetzen? Danach reicht für dieses Konto wieder das Passwort, bis neu eingerichtet wird.",
  "twofa.badge": "2FA",

  "field.username": "Benutzername",
  "field.displayName": "Anzeigename",
  "field.password": "Passwort",
  "field.passwordNew": "Neues Passwort",
  "field.passwordCurrent": "Aktuelles Passwort",
  "field.passwordHint": "Mindestens 10 Zeichen.",
  "field.role": "Rolle",
  "field.email": "E-Mail",



  "settings.title": "Einstellungen",
  "settings.account": "Konto",
  "settings.profile": "Profil",
  "settings.appearance": "Darstellung",
  "settings.mailboxes": "Postfächer",
  "settings.security": "Sicherheit",
  "settings.admin": "Administration",
  "settings.users": "Benutzer",
  "settings.about": "Über Photon",

  "appearance.theme": "Erscheinungsbild",
  "appearance.system": "System",
  "appearance.light": "Hell",
  "appearance.dark": "Dunkel",
  "appearance.language": "Sprache",

  "security.password": "Passwort ändern",
  "security.passwordChanged": "Passwort geändert. Andere Geräte wurden abgemeldet.",
  "security.sessions": "Angemeldete Geräte",
  "security.thisDevice": "Dieses Gerät",
  "security.lastSeen": "Zuletzt aktiv {when}",
  "security.signOutOthers": "Alle anderen abmelden",


  "users.add": "Benutzer hinzufügen",
  "users.admin": "Administrator",
  "users.user": "Benutzer",
  "users.you": "Du",
  "users.disabledBadge": "Deaktiviert",
  "users.resetPassword": "Passwort zurücksetzen",
  "users.makeAdmin": "Zum Administrator machen",
  "users.makeUser": "Adminrechte entziehen",
  "users.disable": "Deaktivieren",
  "users.enable": "Aktivieren",
  "users.deleteConfirm": "{name} wirklich löschen? Die Verbindungen dieses Kontos werden ebenfalls entfernt.",
  "users.created": "Benutzer angelegt",


  "about.version": "Version",
  "about.source": "Quellcode",
  "about.license": "Lizenz",

  "error.generic": "Etwas ist schiefgelaufen.",
  "error.invalid_code": "Der Code stimmt nicht. Prüfe auch die Uhrzeit deines Handys.",
  "error.challenge_expired": "Die Anmeldung ist abgelaufen. Bitte melde dich erneut an.",
  "error.invalid_passkey": "Der Passkey wurde nicht akzeptiert.",
  "error.unknown_passkey": "Diesen Passkey kennt Photon nicht (mehr). Melde dich mit Passwort an und lege ihn neu an.",
  "login.or": "oder",
  "offline.banner": "Offline – du siehst den zuletzt geladenen Stand",
  "login.passkey": "Mit Face ID / Passkey anmelden",
  "passkeys.title": "Passkeys (Face ID, Touch ID)",
  "passkeys.intro": "Anmelden ohne Passwort und Code: Das Gerät bestätigt dich per Face ID, Touch ID, Windows Hello oder Sicherheitsschlüssel. Über den iCloud-Schlüsselbund gilt ein Passkey auf allen deinen Apple-Geräten.",
  "passkeys.add": "Passkey auf diesem Gerät hinzufügen",
  "passkeys.added": "angelegt {when}",
  "passkeys.used": "zuletzt benutzt {when}",
  "passkeys.deleteConfirm": "Passkey „{name}“ entfernen?",
  "passkeys.unsupported": "Dieser Browser kann keine Passkeys.",
  "error.no_pending_setup": "Bitte starte die Einrichtung erneut.",
  "error.two_factor_already_enabled": "Zwei-Faktor-Anmeldung ist bereits aktiv.",
  "error.two_factor_not_enabled": "Zwei-Faktor-Anmeldung ist nicht aktiv.",
  "error.invalid_credentials": "Benutzername oder Passwort ist falsch.",
  "error.account_disabled": "Dieses Konto ist deaktiviert.",
  "error.too_many_attempts": "Zu viele Versuche. Bitte warte ein paar Minuten.",
  "error.validation": "Bitte prüfe deine Eingaben.",
  "error.username_taken": "Dieser Benutzername ist bereits vergeben.",
  "error.wrong_password": "Das aktuelle Passwort stimmt nicht.",
  "error.last_admin": "Es muss mindestens ein aktiver Administrator bleiben.",
  "error.cannot_delete_self": "Du kannst dein eigenes Konto nicht löschen.",
  "error.service_not_configured": "Dieser Dienst ist noch nicht eingerichtet.",
  "error.unreachable": "Der Dienst ist nicht erreichbar.",
  "error.unauthorized": "Die Zugangsdaten wurden abgelehnt.",
  "error.forbidden": "Zugriff verweigert.",
  "error.timeout": "Der Dienst antwortet nicht.",
  "error.bad_response": "Unerwartete Antwort vom Dienst.",
  "error.not_found": "Nicht gefunden – stimmt die Adresse?",
  "error.already_set_up": "Photon ist bereits eingerichtet.",
  "crash.title": "Hier ist etwas schiefgelaufen",
  "crash.text": "Diese Ansicht konnte nicht angezeigt werden. Schick mir die Meldung unten, dann schaue ich es mir an.",
  "crash.updateTitle": "Photon wurde aktualisiert",
  "crash.updateText": "Eine neue Version ist da. Lade die App einmal neu.",
  "crash.reload": "Neu laden",

  "common.copy": "Kopieren",
  "common.copied": "Kopiert",
  "error.public_url_missing": "PUBLIC_URL ist nicht gesetzt.",
  "error.conflict": "Es gibt bereits ein Element mit diesem Namen.",
  "error.invalid": "Ungültige Eingabe.",
  "avatar.upload": "Foto hochladen",
  "avatar.setHint": "Profilfoto festlegen",
  "avatar.fromImmich": "Aus Immich wählen",
  "avatar.remove": "Entfernen",
  "avatar.crop": "Ausschnitt wählen",
  "avatar.cropHint": "Ziehen zum Verschieben, Regler, Mausrad oder zwei Finger zum Zoomen.",
  "avatar.loadFailed": "Das Bild konnte nicht geladen werden.",
  "avatar.zoom": "Zoom",
  "avatar.searchPhotos": "Fotos suchen, z. B. „Strand“",
};

export type MessageKey = keyof typeof de;

const en: Record<MessageKey, string> = {
  ...mailEn,
  ...extraEn,
  ...aiEn,
  ...servicesEn,
  ...remoteEn,
  "app.name": "Photon",
  "app.tagline": "All your mailboxes in one place.",

  "nav.mail": "Mail",
  "viewer.zoomIn": "Zoom in",
  "viewer.zoomOut": "Zoom out",
  "viewer.zoomReset": "Reset to page width",
  "nav.more": "More",
  "nav.settings": "Settings",
  "nav.logout": "Sign out",

  "common.save": "Save",
  "common.saved": "Saved",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.delete": "Delete",
  "common.edit": "Edit",
  "common.back": "Back",
  "common.loading": "Loading …",
  "common.optional": "optional",
  "common.retry": "Try again",
  "common.done": "Done",
  "common.open": "Open",
  "common.connect": "Connect",
  "common.disconnect": "Disconnect",
  "common.check": "Check",
  "common.test": "Test connection",
  "common.enabled": "On",
  "common.disabled": "Off",
  "common.yes": "Yes",
  "common.no": "No",
  "common.or": "or",


  "setup.title": "Welcome to Photon",
  "setup.subtitle": "Create the first account. It automatically becomes an administrator.",
  "setup.submit": "Create account",

  "login.title": "Sign in",
  "login.subtitle": "Sign in with your Photon account.",
  "login.submit": "Sign in",

  "login.codeTitle": "Verification code",
  "login.codeSubtitle": "Enter the 6-digit code from your authenticator app.",
  "login.recoveryTitle": "Recovery code",
  "login.recoverySubtitle": "Enter one of your recovery codes. Each code works only once.",
  "login.code": "Code",
  "login.useRecovery": "No access to the app? Use a recovery code",
  "login.useApp": "Use a code from the authenticator app",
  "login.back": "Back to sign in",
  "login.verify": "Verify",
  "login.recoveryUsed": "Recovery code used. Create new codes under Settings → Security when you can.",

  "twofa.title": "Two-factor sign-in",
  "twofa.off": "Off",
  "twofa.on": "On",
  "twofa.intro": "Besides your password, signing in asks for a code from an authenticator app, e.g. Vaultwarden/Bitwarden, Apple Passwords, 2FAS or Google Authenticator.",
  "twofa.recommend": "Recommended: without a second factor, your password alone opens all your files, documents and photos.",
  "twofa.setup": "Set up",
  "twofa.step1": "Confirm your password to begin.",
  "twofa.step2": "Scan the QR code with your authenticator app, then enter the code it shows.",
  "twofa.manual": "Can't scan? Enter this key:",
  "twofa.openApp": "Open in authenticator app",
  "twofa.continue": "Continue",
  "twofa.activate": "Turn on",
  "twofa.codesTitle": "Recovery codes",
  "twofa.codesIntro": "Keep these codes somewhere safe, e.g. in Vaultwarden. Each code replaces the app code once if you lose your phone. They are shown only now.",
  "twofa.copy": "Copy",
  "twofa.copied": "Copied",
  "twofa.download": "Save as file",
  "twofa.done": "I have saved the codes",
  "twofa.enabled": "Two-factor sign-in is on. Other devices were signed out.",
  "twofa.codesLeft": "{n} of 10 recovery codes left",
  "twofa.newCodes": "New recovery codes",
  "twofa.disable": "Turn off",
  "twofa.disableHint": "Confirm with your password and a code from the app (or a recovery code).",
  "twofa.newCodesHint": "Your old codes stop working.",
  "twofa.disabled": "Two-factor sign-in was turned off.",
  "twofa.adminReset": "Reset two-factor",
  "twofa.adminResetConfirm": "Reset two-factor sign-in for {name}? The password alone will open this account until it is set up again.",
  "twofa.badge": "2FA",

  "field.username": "Username",
  "field.displayName": "Display name",
  "field.password": "Password",
  "field.passwordNew": "New password",
  "field.passwordCurrent": "Current password",
  "field.passwordHint": "At least 10 characters.",
  "field.role": "Role",
  "field.email": "Email",



  "settings.title": "Settings",
  "settings.account": "Account",
  "settings.profile": "Profile",
  "settings.appearance": "Appearance",
  "settings.mailboxes": "Mailboxes",
  "settings.security": "Security",
  "settings.admin": "Administration",
  "settings.users": "Users",
  "settings.about": "About Photon",

  "appearance.theme": "Theme",
  "appearance.system": "System",
  "appearance.light": "Light",
  "appearance.dark": "Dark",
  "appearance.language": "Language",

  "security.password": "Change password",
  "security.passwordChanged": "Password changed. Other devices were signed out.",
  "security.sessions": "Signed-in devices",
  "security.thisDevice": "This device",
  "security.lastSeen": "Last active {when}",
  "security.signOutOthers": "Sign out all others",


  "users.add": "Add user",
  "users.admin": "Administrator",
  "users.user": "User",
  "users.you": "You",
  "users.disabledBadge": "Disabled",
  "users.resetPassword": "Reset password",
  "users.makeAdmin": "Make administrator",
  "users.makeUser": "Remove admin rights",
  "users.disable": "Disable",
  "users.enable": "Enable",
  "users.deleteConfirm": "Really delete {name}? This account's connections are removed as well.",
  "users.created": "User created",


  "about.version": "Version",
  "about.source": "Source code",
  "about.license": "License",

  "error.generic": "Something went wrong.",
  "error.invalid_code": "The code is wrong. Also check the time on your phone.",
  "error.challenge_expired": "Sign-in expired. Please sign in again.",
  "error.invalid_passkey": "The passkey was not accepted.",
  "error.unknown_passkey": "Photon doesn't know this passkey (anymore). Sign in with your password and add it again.",
  "login.or": "or",
  "offline.banner": "Offline – showing what was last loaded",
  "login.passkey": "Sign in with Face ID / passkey",
  "passkeys.title": "Passkeys (Face ID, Touch ID)",
  "passkeys.intro": "Sign in without password or code: your device confirms it's you with Face ID, Touch ID, Windows Hello or a security key. Through iCloud Keychain a passkey works on all your Apple devices.",
  "passkeys.add": "Add a passkey on this device",
  "passkeys.added": "added {when}",
  "passkeys.used": "last used {when}",
  "passkeys.deleteConfirm": "Remove passkey “{name}”?",
  "passkeys.unsupported": "This browser doesn't support passkeys.",
  "error.no_pending_setup": "Please start the setup again.",
  "error.two_factor_already_enabled": "Two-factor sign-in is already on.",
  "error.two_factor_not_enabled": "Two-factor sign-in is not on.",
  "error.invalid_credentials": "Wrong username or password.",
  "error.account_disabled": "This account is disabled.",
  "error.too_many_attempts": "Too many attempts. Please wait a few minutes.",
  "error.validation": "Please check your input.",
  "error.username_taken": "This username is already taken.",
  "error.wrong_password": "The current password is wrong.",
  "error.last_admin": "At least one active administrator must remain.",
  "error.cannot_delete_self": "You cannot delete your own account.",
  "error.service_not_configured": "This service is not set up yet.",
  "error.unreachable": "The service is unreachable.",
  "error.unauthorized": "The credentials were rejected.",
  "error.forbidden": "Access denied.",
  "error.timeout": "The service does not respond.",
  "error.bad_response": "Unexpected response from the service.",
  "error.not_found": "Not found – is the address right?",
  "error.already_set_up": "Photon is already set up.",
  "crash.title": "Something went wrong",
  "crash.text": "This view could not be shown. Please report the message below.",
  "crash.updateTitle": "Photon was updated",
  "crash.updateText": "A new version is available. Please reload the app.",
  "crash.reload": "Reload",

  "common.copy": "Copy",
  "common.copied": "Copied",
  "error.public_url_missing": "PUBLIC_URL is not set.",
  "error.conflict": "An item with this name already exists.",
  "error.invalid": "Invalid input.",
  "avatar.upload": "Upload photo",
  "avatar.setHint": "Set a profile picture",
  "avatar.fromImmich": "Choose from Immich",
  "avatar.remove": "Remove",
  "avatar.crop": "Choose the crop",
  "avatar.cropHint": "Drag to move; slider, mouse wheel or two fingers to zoom.",
  "avatar.loadFailed": "The picture could not be loaded.",
  "avatar.zoom": "Zoom",
  "avatar.searchPhotos": "Search photos, e.g. “beach”",
};

const dictionaries: Record<Locale, Record<MessageKey, string>> = { de, en };

export function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem("photon.locale");
    if (stored === "de" || stored === "en") return stored;
  } catch {
    /* ignore */
  }
  return navigator.language.toLowerCase().startsWith("de") ? "de" : "en";
}

export function makeT(locale: Locale) {
  const dict = dictionaries[locale];
  return (key: MessageKey, vars?: Record<string, string | number>) => {
    let s = dict[key] ?? de[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}

export type T = ReturnType<typeof makeT>;

export const I18nContext = createContext<{ locale: Locale; t: T }>({ locale: "de", t: makeT("de") });

export function useT() {
  return useContext(I18nContext);
}

/** Translate an API error code to a human message. */
export function errorMessage(t: T, err: unknown) {
  const e = err as { code?: string; detail?: string } | null;
  const code = e?.code;
  const key = `error.${code}` as MessageKey;
  const msg = code && key in de ? t(key) : t("error.generic");
  // Upstream HTTP status helps when something unexpected comes back.
  const status = code === "bad_response" && e?.detail ? /HTTP \d{3}/.exec(e.detail)?.[0] : null;
  if (status) return `${msg} (${status})`;
  // Unexpected answers from Claude: show what came back, so the cause can be found.
  // Connection problems with Nextcloud/Paperless: the detail tells what went wrong (HTTP status, DNS …).
  if (code && /^(dav_failed|dav_unreachable|paperless_failed|paperless_unreachable|paperless_not_found)$/.test(code) && e?.detail) return `${msg} (${e.detail.replace(/\s+/g, " ").slice(0, 160)})`;
  if ((code === "ai_failed" || code === "ai_unreachable") && e?.detail) return `${msg} (${e.detail.replace(/\s+/g, " ").slice(0, 180)})`;
  return msg;
}
