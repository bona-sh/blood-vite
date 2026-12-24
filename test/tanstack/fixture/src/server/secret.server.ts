export const SERVER_SECRET = 'SERVER_ONLY_SECRET_999'

export function deriveFromSecret() {
  const verified = SERVER_SECRET.startsWith('SERVER_ONLY_') && SERVER_SECRET.endsWith('_999')
  return {
    status: verified ? 'ok-derived' : 'invalid',
    length: SERVER_SECRET.length,
  }
}
