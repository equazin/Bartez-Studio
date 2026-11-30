import type { Metadata } from "next";
import { HomeBlueWholesale } from "@/components/HomeBlueWholesale";

// Solo el canonical: el título y el Open Graph los define el layout raíz.
export const metadata: Metadata = { alternates: { canonical: "/" } };

export const revalidate = 3600;

export default function Home() {
  return <HomeBlueWholesale />;
}
