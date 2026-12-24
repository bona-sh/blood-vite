import { calc35 } from "./mod35"
export interface Node36 {
  id: number
  tag: string
  score: number
}

export type Formatter36 = (v: number) => string

export function calc36(x: number): number {
  const base: number = calc35(x) + 36
  return base
}

export function buildNode36(seed: number): Node36 {
  return { id: 36, tag: "large-36", score: calc36(seed) }
}
