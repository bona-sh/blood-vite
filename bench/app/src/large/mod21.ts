import { calc20 } from "./mod20"
export interface Node21 {
  id: number
  tag: string
  score: number
}

export type Formatter21 = (v: number) => string

export function calc21(x: number): number {
  const base: number = calc20(x) + 21
  return base
}

export function buildNode21(seed: number): Node21 {
  return { id: 21, tag: "large-21", score: calc21(seed) }
}
