export const VERCEL_TOKEN_KEYCHAIN_SERVICE = "timthink-vercel";
export const VERCEL_TOKEN_SETUP_COMMAND = `security add-generic-password -U -a "$USER" -s ${VERCEL_TOKEN_KEYCHAIN_SERVICE} -w`;
