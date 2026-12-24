import { createServerFn } from '@tanstack/react-start'
import { deriveFromSecret } from './secret.server'

export const deriveSecretToken = createServerFn({ method: 'POST' }).handler(async () => {
  return deriveFromSecret()
})
