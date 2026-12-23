import { compute9 } from "./mod9"
export interface Metric10 {
  id: number
  label: string
  value: number
}

export function compute10(n: number): number {
  return compute9(n) + 10
}

export function createMetric10(seed: number): Metric10 {
  return {
    id: 10,
    label: "module-10",
    value: compute10(seed),
  }
}
