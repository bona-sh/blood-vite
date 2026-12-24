import { calc66 } from "./mod66"
export interface Node67 {
  id: number
  tag: string
  score: number
}

export type Formatter67 = (v: number) => string

export function calc67(x: number): number {
  const base: number = calc66(x) + 67
  return base
}

export function buildNode67(seed: number): Node67 {
  return { id: 67, tag: "large-67", score: calc67(seed) }
}
