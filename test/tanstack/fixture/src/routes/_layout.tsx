import { Outlet, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_layout')({
  component: LayoutWrapper,
})

function LayoutWrapper() {
  return (
    <div data-testid="layout-shell" data-layout="pathless">
      <p data-testid="layout-banner">Pathless Layout Shell</p>
      <Outlet />
    </div>
  )
}
