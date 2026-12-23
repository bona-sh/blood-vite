import { calc22 } from "./mod22"
export interface Node23 {
  id: number
  tag: string
  score: number
}

export type Formatter23 = (v: number) => string

export function calc23(x: number): number {
  const base: number = calc22(x) + 23
  return base
}

export function buildNode23(seed: number): Node23 {
  return { id: 23, tag: "large-23", score: calc23(seed) }
}
