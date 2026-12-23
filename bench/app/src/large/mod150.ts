import { calc149 } from "./mod149"
export interface Node150 {
  id: number
  tag: string
  score: number
}

export type Formatter150 = (v: number) => string

export function calc150(x: number): number {
  const base: number = calc149(x) + 150
  return base
}

export function buildNode150(seed: number): Node150 {
  return { id: 150, tag: "large-150", score: calc150(seed) }
}
