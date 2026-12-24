export type Only = string
export abstract class Deep<T> {
  #x = 1
  constructor(readonly t: T, public declare_?: string) {}
  get x() { return this.#x }
}
