import { calc32 } from "./mod32"
export interface Node33 {
  id: number
  tag: string
  score: number
}

export type Formatter33 = (v: number) => string

export function calc33(x: number): number {
  const base: number = calc32(x) + 33
  return base
}

export function buildNode33(seed: number): Node33 {
  return { id: 33, tag: "large-33", score: calc33(seed) }
}
