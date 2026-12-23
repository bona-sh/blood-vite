import { calc132 } from "./mod132"
export interface Node133 {
  id: number
  tag: string
  score: number
}

export type Formatter133 = (v: number) => string

export function calc133(x: number): number {
  const base: number = calc132(x) + 133
  return base
}

export function buildNode133(seed: number): Node133 {
  return { id: 133, tag: "large-133", score: calc133(seed) }
}
