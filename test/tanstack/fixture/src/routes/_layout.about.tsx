import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_layout/about')({
  component: AboutPage,
})

function AboutPage() {
  return (
    <section data-testid="about-page">
      <h1 data-testid="about-heading">About TanStack Oracle</h1>
    </section>
  )
}
