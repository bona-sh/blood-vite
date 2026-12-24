import { calc137 } from "./mod137"
export interface Node138 {
  id: number
  tag: string
  score: number
}

export type Formatter138 = (v: number) => string

export function calc138(x: number): number {
  const base: number = calc137(x) + 138
  return base
}

export function buildNode138(seed: number): Node138 {
  return { id: 138, tag: "large-138", score: calc138(seed) }
}
