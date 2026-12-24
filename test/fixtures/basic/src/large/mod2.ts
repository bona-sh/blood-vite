import { calc1 } from "./mod1"
export interface Node2 {
  id: number
  tag: string
  score: number
}

export type Formatter2 = (v: number) => string

export function calc2(x: number): number {
  const base: number = calc1(x) + 2
  return base
}

export function buildNode2(seed: number): Node2 {
  return { id: 2, tag: "large-2", score: calc2(seed) }
}
