import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/posts/$postId')({
  loader: ({ params }) => ({
    postId: params.postId,
    title: `Oracle Post #${params.postId}`,
  }),
  component: PostPage,
})

function PostPage() {
  const data = Route.useLoaderData()
  return (
    <article data-testid="post-page">
      <h1 data-testid="post-title">{data.title}</h1>
      <p data-testid="post-id">ID: {data.postId}</p>
    </article>
  )
}
