import { calc11 } from "./mod11"
export interface Node12 {
  id: number
  tag: string
  score: number
}

export type Formatter12 = (v: number) => string

export function calc12(x: number): number {
  const base: number = calc11(x) + 12
  return base
}

export function buildNode12(seed: number): Node12 {
  return { id: 12, tag: "large-12", score: calc12(seed) }
}
