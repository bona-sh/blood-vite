import { calc53 } from "./mod53"
export interface Node54 {
  id: number
  tag: string
  score: number
}

export type Formatter54 = (v: number) => string

export function calc54(x: number): number {
  const base: number = calc53(x) + 54
  return base
}

export function buildNode54(seed: number): Node54 {
  return { id: 54, tag: "large-54", score: calc54(seed) }
}
