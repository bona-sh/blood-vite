import { calc67 } from "./mod67"
export interface Node68 {
  id: number
  tag: string
  score: number
}

export type Formatter68 = (v: number) => string

export function calc68(x: number): number {
  const base: number = calc67(x) + 68
  return base
}

export function buildNode68(seed: number): Node68 {
  return { id: 68, tag: "large-68", score: calc68(seed) }
}
