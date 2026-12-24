import type { ReactNode } from 'react'
import { HeadContent, Link, Outlet, Scripts, createRootRoute } from '@tanstack/react-router'
import '../styles.css'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'TanStack Start Oracle' },
    ],
    links: [{ rel: 'icon', href: 'data:,' }],
  }),
  component: RootComponent,
})

function RootComponent() {
  return (
    <RootDocument>
      <header>
        <nav data-testid="main-nav">
          <Link to="/" data-testid="nav-home">
            Home
          </Link>
          {' | '}
          <Link to="/posts/$postId" params={{ postId: '42' }} data-testid="nav-post-42">
            Post 42
          </Link>
          {' | '}
          <Link to="/about" data-testid="nav-about">
            About
          </Link>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
    </RootDocument>
  )
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
