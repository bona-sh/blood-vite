import { compute7 } from "./mod7"
export interface Metric8 {
  id: number
  label: string
  value: number
}

export function compute8(n: number): number {
  return compute7(n) + 8
}

export function createMetric8(seed: number): Metric8 {
  return {
    id: 8,
    label: "module-8",
    value: compute8(seed),
  }
}
