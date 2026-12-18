import { ResearchHeader } from "../research-header";
import { ProlepsisWorkbench } from "./prolepsis-workbench";

export const metadata = {
  title: "Prolepsis — Akribeia",
  description:
    "Full-universe 12-month ML percentile ranking (never an expected return or price target) beside P(beat), a research classifier's probability of a top-22% return over the next 21 trading days, each with its as-of date and live-price provenance.",
};

export default function ProlepsisPage() {
  return (
    <>
      <ResearchHeader active="prolepsis" />
      <main id="main-content" tabIndex={-1}>
        <ProlepsisWorkbench />
      </main>
    </>
  );
}
