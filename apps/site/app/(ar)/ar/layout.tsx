import type { ReactNode } from "react";
import { Document, metadataOf } from "@/components/document";
import "../../globals.css";

export { viewport } from "@/components/document";
export const metadata = metadataOf("ar");

export default function Layout({ children }: { children: ReactNode }) {
  return <Document locale="ar">{children}</Document>;
}
