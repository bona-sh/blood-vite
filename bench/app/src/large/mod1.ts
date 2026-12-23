export interface Node1 {
  id: number
  tag: string
  score: number
}

export type Formatter1 = (v: number) => string

export function calc1(x: number): number {
  const base: number = x * 3 + 1
  return base
}

export function buildNode1(seed: number): Node1 {
  return { id: 1, tag: "large-1", score: calc1(seed) }
}
