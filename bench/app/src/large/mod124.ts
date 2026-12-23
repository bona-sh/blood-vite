import { calc123 } from "./mod123"
export interface Node124 {
  id: number
  tag: string
  score: number
}

export type Formatter124 = (v: number) => string

export function calc124(x: number): number {
  const base: number = calc123(x) + 124
  return base
}

export function buildNode124(seed: number): Node124 {
  return { id: 124, tag: "large-124", score: calc124(seed) }
}
