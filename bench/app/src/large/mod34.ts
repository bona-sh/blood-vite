import { calc33 } from "./mod33"
export interface Node34 {
  id: number
  tag: string
  score: number
}

export type Formatter34 = (v: number) => string

export function calc34(x: number): number {
  const base: number = calc33(x) + 34
  return base
}

export function buildNode34(seed: number): Node34 {
  return { id: 34, tag: "large-34", score: calc34(seed) }
}
