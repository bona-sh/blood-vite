import { calc105 } from "./mod105"
export interface Node106 {
  id: number
  tag: string
  score: number
}

export type Formatter106 = (v: number) => string

export function calc106(x: number): number {
  const base: number = calc105(x) + 106
  return base
}

export function buildNode106(seed: number): Node106 {
  return { id: 106, tag: "large-106", score: calc106(seed) }
}
