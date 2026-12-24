import { calc16 } from "./mod16"
export interface Node17 {
  id: number
  tag: string
  score: number
}

export type Formatter17 = (v: number) => string

export function calc17(x: number): number {
  const base: number = calc16(x) + 17
  return base
}

export function buildNode17(seed: number): Node17 {
  return { id: 17, tag: "large-17", score: calc17(seed) }
}
