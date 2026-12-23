import { calc152 } from "./mod152"
export interface Node153 {
  id: number
  tag: string
  score: number
}

export type Formatter153 = (v: number) => string

export function calc153(x: number): number {
  const base: number = calc152(x) + 153
  return base
}

export function buildNode153(seed: number): Node153 {
  return { id: 153, tag: "large-153", score: calc153(seed) }
}
