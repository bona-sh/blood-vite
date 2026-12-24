import { greet } from "./lazy";
self.onmessage = () => greet(import.meta.env.MODE);
