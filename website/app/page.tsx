import Hero from "@/components/Hero";
import Features from "@/components/Features";
import ContractGuard from "@/components/ContractGuard";
import Installation from "@/components/Installation";
import QuickStart from "@/components/QuickStart";
import Examples from "@/components/Examples";
import CTA from "@/components/CTA";

export default function Home() {
  return (
    <>
      <Hero />
      <Features />
      <ContractGuard />
      <Installation />
      <QuickStart />
      <Examples />
      <CTA />
    </>
  );
}
