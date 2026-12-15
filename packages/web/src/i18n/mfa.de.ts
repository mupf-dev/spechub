/**
 * Second factor (REQ-1.33): account section "Zweiter Faktor", second sign-in step, forced
 * enrolment, re-authentication and the workspace setting. Kept in its own block (spread into
 * `de`) so parallel work in `de.ts` merges cleanly.
 */
export const mfaDe = {
  'mfa.title': 'Zweiter Faktor',
  'mfa.lead':
    'Schützt das Konto zusätzlich zum Passwort: Authenticator-App (TOTP) oder Passkey. Wiederherstellungscodes helfen, wenn das Gerät verloren geht.',
  'mfa.leadRequired':
    'Ihr Workspace verlangt einen zweiten Faktor. Mindestens eine Authenticator-App oder ein Passkey muss eingerichtet bleiben.',
  'mfa.notLocal':
    'Ihr Konto meldet sich über den Identitätsanbieter an. Den zweiten Faktor verwaltet dieser.',
  'mfa.saved': 'Zweiter Faktor eingerichtet',
  'mfa.remove': 'Entfernen',
  'mfa.totp.title': 'Authenticator-App',
  'mfa.totp.lead':
    'Eine App wie Aegis, 2FAS, FreeOTP oder Google Authenticator erzeugt alle 30 Sekunden einen sechsstelligen Code.',
  'mfa.totp.setup': 'Authenticator-App einrichten',
  'mfa.totp.scan': 'QR-Code mit der App scannen und den angezeigten Code eingeben.',
  'mfa.totp.qrLabel': 'QR-Code für die Authenticator-App',
  'mfa.totp.manual': 'Schlüssel manuell eingeben',
  'mfa.totp.code': 'Sechsstelliger Code',
  'mfa.totp.confirm': 'Bestätigen',
  'mfa.totp.none': 'Nicht eingerichtet.',
  'mfa.totp.enabledSince': 'Eingerichtet am {date}.',
  'mfa.totp.confirmRemove': 'Authenticator-App entfernen? Ihre Codes gelten danach nicht mehr.',
  'mfa.passkey.title': 'Passkeys',
  'mfa.passkey.lead':
    'Passkeys nutzen Fingerabdruck, Gesichtserkennung, Geräte-PIN oder einen Sicherheitsschlüssel.',
  'mfa.passkey.name': 'Name',
  'mfa.passkey.namePlaceholder': 'z. B. Laptop oder YubiKey',
  'mfa.passkey.add': 'Passkey hinzufügen',
  'mfa.passkey.none': 'Keine Passkeys.',
  'mfa.passkey.synced': 'synchronisiert',
  'mfa.passkey.confirmRemove': 'Passkey „{name}“ entfernen?',
  'mfa.recovery.title': 'Wiederherstellungscodes',
  'mfa.recovery.hint':
    'Jeder Code funktioniert einmal, falls Sie keinen Zugriff auf Ihre App oder Ihren Passkey haben. Sicher ablegen (z. B. im Passwortmanager); gespeichert wird nur ein Hash.',
  'mfa.recovery.fileHeading': 'SpecHub – Wiederherstellungscodes (jeder Code einmal gültig)',
  'mfa.recovery.download': 'Als Datei speichern',
  'mfa.recovery.done': 'Codes sind gesichert',
  'mfa.recovery.confirmClose':
    'Die Codes wurden weder kopiert noch gespeichert und werden nicht erneut angezeigt. Trotzdem schließen?',
  'mfa.recovery.remaining': '{n} unbenutzte Codes.',
  'mfa.recovery.new': 'Neue Codes erzeugen',
  'mfa.recovery.confirmNew': 'Neue Codes erzeugen? Die bisherigen werden ungültig.',
  'mfa.login.title': 'Zweiter Faktor',
  'mfa.login.passkey': 'Mit Passkey bestätigen',
  'mfa.login.confirm': 'Bestätigen',
  'mfa.login.recoveryCode': 'Wiederherstellungscode',
  'mfa.login.useRecovery': 'Wiederherstellungscode verwenden',
  'mfa.login.useTotp': 'Code aus der App verwenden',
  'mfa.login.back': 'Zurück zur Anmeldung',
  'mfa.enrol.title': 'Zweiten Faktor einrichten',
  'mfa.enrol.lead':
    'Ihr Workspace verlangt einen zweiten Faktor. Richten Sie jetzt eine Authenticator-App oder einen Passkey ein, um die Anmeldung abzuschließen.',
  'mfa.reauth.title': 'Identität bestätigen',
  'mfa.reauth.lead':
    'Für diese Änderung muss die letzte Anmeldung jünger als 5 Minuten sein. Bitte bestätigen Sie erneut.',
  'mfa.reauth.confirm': 'Bestätigen',
  'mfa.reauth.oidc': 'Erneut beim Identitätsanbieter anmelden',
  'mfa.setting.title': 'Zweiter Faktor',
  'mfa.setting.lead':
    'Gilt für lokale Konten. Wer noch keinen Faktor hat, richtet ihn bei der nächsten Anmeldung ein; OIDC-Konten nutzen die Vorgaben des Identitätsanbieters.',
  'mfa.setting.label': 'Pflicht für',
  'mfa.setting.off': 'niemanden (freiwillig)',
  'mfa.setting.admins': 'Workspace-Admins',
  'mfa.setting.all': 'alle lokalen Konten',
  'mfa.setting.saved': 'Einstellung zum zweiten Faktor gespeichert',
  'mfa.admin.badge': '2FA',
  'mfa.admin.hasFactor': 'Zweiter Faktor eingerichtet',
  'mfa.admin.reset': 'Zweiten Faktor zurücksetzen',
  'mfa.admin.confirmReset':
    'Zweiten Faktor von {name} zurücksetzen? App, Passkeys und Wiederherstellungscodes werden entfernt und alle Sitzungen beendet.',
  'mfa.admin.resetDone': 'Zweiter Faktor von {name} zurückgesetzt',
};
