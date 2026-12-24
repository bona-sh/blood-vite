import { calc21 } from "./mod21"
export interface Node22 {
  id: number
  tag: string
  score: number
}

export type Formatter22 = (v: number) => string

export function calc22(x: number): number {
  const base: number = calc21(x) + 22
  return base
}

export function buildNode22(seed: number): Node22 {
  return { id: 22, tag: "large-22", score: calc22(seed) }
}
