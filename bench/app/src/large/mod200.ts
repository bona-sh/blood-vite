import { calc199 } from "./mod199"
export interface Node200 {
  id: number
  tag: string
  score: number
}

export type Formatter200 = (v: number) => string

export function calc200(x: number): number {
  const base: number = calc199(x) + 200
  return base
}

export function buildNode200(seed: number): Node200 {
  return { id: 200, tag: "large-200", score: calc200(seed) }
}
