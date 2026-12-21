import type { ResearchRow } from "../../research-data";

const percent = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined ? "unavailable" : `${(value * 100).toFixed(digits)}%`;

/**
 * A fund never gets a stock grade. A leveraged index fund (TQQQ, SPXL, SOXL) shows the grade
 * of the index it tracks, labelled as the index's grade, with the fund's leverage and realized
 * one-year volatility beside it. A fund that holds no stocks (IBIT) says what it holds.
 */
export function FundGradeSection({ fund }: { fund: ResearchRow }) {
  const grade = fund.indexGrade;
  if (grade === undefined) {
    if (fund.fundKind === undefined) return null;
    return (
      <section className="security-radar" aria-labelledby="fund-kind-heading">
        <div className="security-section-heading">
          <div>
            <p className="mono-label">FUND / NOT GRADED</p>
            <h2 id="fund-kind-heading">{fund.fundKind}</h2>
          </div>
        </div>
        <div className="research-empty" role="status">
          <strong>Not graded.</strong>
          <span>
            {fund.ticker} holds no stocks, so neither the stock model nor an index grade applies.
          </span>
        </div>
      </section>
    );
  }
  return (
    <section className="security-radar" aria-labelledby="index-grade-heading">
      <div className="security-section-heading">
        <div>
          <p className="mono-label">GRADE OF THE UNDERLYING INDEX / NOT OF THE FUND</p>
          <h2 id="index-grade-heading">
            {grade.index}: {grade.grade} ({grade.composite.toFixed(2)} / 12)
          </h2>
        </div>
        <p>
          {grade.leverage}x daily leverage · fund volatility {percent(grade.realizedVol1y)} a year
        </p>
      </div>
      <div className="research-empty" role="note">
        <strong>
          This is the {grade.index}&apos;s grade, not a grade of {fund.ticker}.
        </strong>
        <span>
          {fund.ticker} resets {grade.leverage}x leverage daily; its realized one-year volatility is{" "}
          {percent(grade.realizedVol1y)}. A good index grade does not make a {grade.leverage}x fund
          low-risk.
        </span>
      </div>
      <table className="security-pillar-table">
        <tbody>
          {Object.entries(grade.grades).map(([pillar, letter]) => (
            <tr key={pillar}>
              <th scope="row">{pillar}</th>
              <td>{letter ?? "Unavailable"}</td>
              <td>{grade.pillars[pillar]?.toFixed(2) ?? "—"} / 12</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mono-label">
        {grade.weighting === "index" ? "Index-weighted" : "Equal-weighted"} over {grade.nRated} of{" "}
        {grade.nConstituents} constituents ({percent(grade.coverage)} of index weight;{" "}
        {percent(grade.notInUniverse)} outside the scored universe, {percent(grade.notRated)} not
        rated). Weights: {grade.issuer} {fund.ticker} daily holdings
        {grade.asOf === null ? "" : `, ${grade.asOf}`}
        {grade.stale ? " (last good file)" : ""}. Equal-weight model.
      </p>
    </section>
  );
}
