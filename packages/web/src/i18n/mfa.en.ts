import type { mfaDe } from './mfa.de';

/** English counterpart of `mfaDe` (same keys and placeholders). */
export const mfaEn: Record<keyof typeof mfaDe, string> = {
  'mfa.title': 'Second factor',
  'mfa.lead':
    'Protects the account in addition to the password: authenticator app (TOTP) or passkey. Recovery codes help if the device is lost.',
  'mfa.leadRequired':
    'Your workspace requires a second factor. At least one authenticator app or passkey must stay set up.',
  'mfa.notLocal':
    'Your account signs in via the identity provider, which manages the second factor.',
  'mfa.saved': 'Second factor set up',
  'mfa.remove': 'Remove',
  'mfa.totp.title': 'Authenticator app',
  'mfa.totp.lead':
    'An app such as Aegis, 2FAS, FreeOTP or Google Authenticator shows a six-digit code every 30 seconds.',
  'mfa.totp.setup': 'Set up authenticator app',
  'mfa.totp.scan': 'Scan the QR code with the app and enter the code it shows.',
  'mfa.totp.qrLabel': 'QR code for the authenticator app',
  'mfa.totp.manual': 'Enter the key manually',
  'mfa.totp.code': 'Six-digit code',
  'mfa.totp.confirm': 'Confirm',
  'mfa.totp.none': 'Not set up.',
  'mfa.totp.enabledSince': 'Set up on {date}.',
  'mfa.totp.confirmRemove': 'Remove the authenticator app? Its codes will no longer work.',
  'mfa.passkey.title': 'Passkeys',
  'mfa.passkey.lead':
    'Passkeys use your fingerprint, face recognition, device PIN or a security key.',
  'mfa.passkey.name': 'Name',
  'mfa.passkey.namePlaceholder': 'e.g. laptop or YubiKey',
  'mfa.passkey.add': 'Add passkey',
  'mfa.passkey.none': 'No passkeys.',
  'mfa.passkey.synced': 'synced',
  'mfa.passkey.confirmRemove': 'Remove passkey “{name}”?',
  'mfa.recovery.title': 'Recovery codes',
  'mfa.recovery.hint':
    'Each code works once if you cannot use your app or passkey. Store them safely (e.g. in a password manager); only a hash is kept.',
  'mfa.recovery.fileHeading': 'SpecHub – recovery codes (each code works once)',
  'mfa.recovery.download': 'Save as file',
  'mfa.recovery.done': 'Codes are stored safely',
  'mfa.recovery.confirmClose':
    'The codes were neither copied nor saved and will not be shown again. Close anyway?',
  'mfa.recovery.remaining': '{n} unused codes.',
  'mfa.recovery.new': 'Create new codes',
  'mfa.recovery.confirmNew': 'Create new codes? The current ones stop working.',
  'mfa.login.title': 'Second factor',
  'mfa.login.passkey': 'Confirm with passkey',
  'mfa.login.confirm': 'Confirm',
  'mfa.login.recoveryCode': 'Recovery code',
  'mfa.login.useRecovery': 'Use a recovery code',
  'mfa.login.useTotp': 'Use a code from the app',
  'mfa.login.back': 'Back to sign-in',
  'mfa.enrol.title': 'Set up a second factor',
  'mfa.enrol.lead':
    'Your workspace requires a second factor. Set up an authenticator app or a passkey now to finish signing in.',
  'mfa.reauth.title': 'Confirm your identity',
  'mfa.reauth.lead': 'This change needs a sign-in within the last 5 minutes. Please confirm again.',
  'mfa.reauth.confirm': 'Confirm',
  'mfa.reauth.oidc': 'Sign in again at the identity provider',
  'mfa.setting.title': 'Second factor',
  'mfa.setting.lead':
    'Applies to local accounts. Users without a factor set one up at their next sign-in; OIDC accounts follow the identity provider.',
  'mfa.setting.label': 'Required for',
  'mfa.setting.off': 'nobody (optional)',
  'mfa.setting.admins': 'workspace admins',
  'mfa.setting.all': 'all local accounts',
  'mfa.setting.saved': 'Second factor setting saved',
  'mfa.admin.badge': '2FA',
  'mfa.admin.hasFactor': 'Second factor set up',
  'mfa.admin.reset': 'Reset second factor',
  'mfa.admin.confirmReset':
    "Reset {name}'s second factor? App, passkeys and recovery codes are removed and all sessions end.",
  'mfa.admin.resetDone': "{name}'s second factor was reset",
};
