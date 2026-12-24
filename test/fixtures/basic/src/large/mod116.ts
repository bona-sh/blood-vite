import { calc115 } from "./mod115"
export interface Node116 {
  id: number
  tag: string
  score: number
}

export type Formatter116 = (v: number) => string

export function calc116(x: number): number {
  const base: number = calc115(x) + 116
  return base
}

export function buildNode116(seed: number): Node116 {
  return { id: 116, tag: "large-116", score: calc116(seed) }
}
