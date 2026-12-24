import { calc136 } from "./mod136"
export interface Node137 {
  id: number
  tag: string
  score: number
}

export type Formatter137 = (v: number) => string

export function calc137(x: number): number {
  const base: number = calc136(x) + 137
  return base
}

export function buildNode137(seed: number): Node137 {
  return { id: 137, tag: "large-137", score: calc137(seed) }
}
