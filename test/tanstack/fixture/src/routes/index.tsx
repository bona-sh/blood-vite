import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { deriveSecretToken } from '../server/secret'

export const Route = createFileRoute('/')({
  component: HomePage,
})

function HomePage() {
  const [count, setCount] = useState(0)
  const [rpcResult, setRpcResult] = useState('idle')
  const callSecret = useServerFn(deriveSecretToken)

  async function handleRpc() {
    const res = await callSecret()
    setRpcResult(`${res.status}:${res.length}`)
  }

  return (
    <section data-testid="home-page">
      <h1 data-testid="home-heading" className="accent">
        TanStack Start Oracle Home
      </h1>
      <button type="button" data-testid="counter-btn" onClick={() => setCount((c) => c + 1)}>
        Count: {count}
      </button>
      <button type="button" data-testid="rpc-btn" onClick={handleRpc}>
        Call Server Fn
      </button>
      <p data-testid="rpc-result">{rpcResult}</p>
    </section>
  )
}
