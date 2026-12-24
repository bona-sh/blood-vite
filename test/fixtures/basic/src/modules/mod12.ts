import { compute11 } from "./mod11"
export interface Metric12 {
  id: number
  label: string
  value: number
}

export function compute12(n: number): number {
  return compute11(n) + 12
}

export function createMetric12(seed: number): Metric12 {
  return {
    id: 12,
    label: "module-12",
    value: compute12(seed),
  }
}
