import { calc196 } from "./mod196"
export interface Node197 {
  id: number
  tag: string
  score: number
}

export type Formatter197 = (v: number) => string

export function calc197(x: number): number {
  const base: number = calc196(x) + 197
  return base
}

export function buildNode197(seed: number): Node197 {
  return { id: 197, tag: "large-197", score: calc197(seed) }
}
