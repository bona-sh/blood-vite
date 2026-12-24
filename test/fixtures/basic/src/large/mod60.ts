import { calc59 } from "./mod59"
export interface Node60 {
  id: number
  tag: string
  score: number
}

export type Formatter60 = (v: number) => string

export function calc60(x: number): number {
  const base: number = calc59(x) + 60
  return base
}

export function buildNode60(seed: number): Node60 {
  return { id: 60, tag: "large-60", score: calc60(seed) }
}
