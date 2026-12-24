import { calc65 } from "./mod65"
export interface Node66 {
  id: number
  tag: string
  score: number
}

export type Formatter66 = (v: number) => string

export function calc66(x: number): number {
  const base: number = calc65(x) + 66
  return base
}

export function buildNode66(seed: number): Node66 {
  return { id: 66, tag: "large-66", score: calc66(seed) }
}
