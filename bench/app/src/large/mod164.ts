import { calc163 } from "./mod163"
export interface Node164 {
  id: number
  tag: string
  score: number
}

export type Formatter164 = (v: number) => string

export function calc164(x: number): number {
  const base: number = calc163(x) + 164
  return base
}

export function buildNode164(seed: number): Node164 {
  return { id: 164, tag: "large-164", score: calc164(seed) }
}
