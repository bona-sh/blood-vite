import { calc160 } from "./mod160"
export interface Node161 {
  id: number
  tag: string
  score: number
}

export type Formatter161 = (v: number) => string

export function calc161(x: number): number {
  const base: number = calc160(x) + 161
  return base
}

export function buildNode161(seed: number): Node161 {
  return { id: 161, tag: "large-161", score: calc161(seed) }
}
