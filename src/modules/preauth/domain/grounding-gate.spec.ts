import {
  CITATION_OVERLAP_THRESHOLD,
  MIN_CITATION_COVERAGE,
  evaluateGrounding,
  type EvidenceSource,
} from './grounding-gate';

/**
 * The grounded-citation gate is the one output control in the narrative pipeline
 * that must give the same verdict years later without a model endpoint, so it is
 * tested as a pure function over an explicit evidence set. Every case below is a
 * hallucination shape observed in LLM clinical drafting, not an invented one.
 */
const SOURCES: EvidenceSource[] = [
  {
    id: 'order:procedure',
    text: '29881 arthroscopic partial medial meniscectomy of the knee',
  },
  { id: 'order:diagnoses', text: 'M23.221 S83.241' },
  {
    id: 'layer[0]:L2',
    text: 'L2 DHA prior authorization required for knee arthroscopy; conservative therapy of 6 weeks must be documented',
  },
  {
    id: 'retrieval[0]:payer-playbook',
    text: 'Payer requires MRI report confirming meniscal tear and a trial of physiotherapy before arthroscopy is approved',
  },
];

const GROUNDED = {
  indication: 'Medial meniscal tear M23.221 confirmed on MRI report',
  priorTreatment: 'Trial of physiotherapy documented over 6 weeks',
  clinicalJustification:
    'Arthroscopic partial medial meniscectomy 29881 is indicated after a failed trial of physiotherapy',
  supportingEvidence: [
    'MRI report confirming meniscal tear',
    'L2 DHA prior authorization required for knee arthroscopy',
  ],
};

describe('evaluateGrounding — thresholds', () => {
  it('keeps the paraphrase threshold below verbatim quotation', () => {
    // A gate that demanded every token would fail on ordinary paraphrase and
    // would be switched off, which costs more safety than it buys.
    expect(CITATION_OVERLAP_THRESHOLD).toBeGreaterThan(0);
    expect(CITATION_OVERLAP_THRESHOLD).toBeLessThan(1);
    expect(MIN_CITATION_COVERAGE).toBeGreaterThan(0.5);
  });
});

describe('evaluateGrounding — accepts grounded output', () => {
  const verdict = evaluateGrounding({
    sections: GROUNDED,
    sources: SOURCES,
    allowedCodes: ['29881', 'M23.221', 'S83.241'],
  });

  it('passes a narrative whose claims all trace to supplied evidence', () => {
    expect(verdict.grounded).toBe(true);
    expect(verdict.violations).toHaveLength(0);
  });

  it('resolves each citation to the source that supports it', () => {
    expect(verdict.resolved).toHaveLength(2);
    expect(verdict.citationCoverage).toBe(1);
  });

  it('accepts a quantity that the evidence expresses differently', () => {
    // "6 weeks" in the rule text, "6-week" in the narrative: same fact, two
    // surface forms. The number is what cannot be paraphrased away.
    const paraphrased = evaluateGrounding({
      sections: { ...GROUNDED, priorTreatment: 'Completed a 6-week physiotherapy trial' },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    expect(paraphrased.grounded).toBe(true);
  });
});

describe('evaluateGrounding — refuses extrinsic hallucination', () => {
  it('rejects a diagnosis code that is on no source and not on the order', () => {
    const verdict = evaluateGrounding({
      sections: {
        ...GROUNDED,
        indication: 'Chronic osteoarthritis M17.11 with meniscal tear',
      },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221', 'S83.241'],
    });
    expect(verdict.grounded).toBe(false);
    expect(verdict.violations.map((v) => v.kind)).toContain('UNKNOWN_CODE');
    expect(verdict.reason).toMatch(/M17\.11/);
  });

  it('rejects an invented quantity', () => {
    const verdict = evaluateGrounding({
      sections: {
        ...GROUNDED,
        priorTreatment: 'Trial of physiotherapy documented over 14 weeks',
      },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    expect(verdict.grounded).toBe(false);
    expect(verdict.violations.map((v) => v.kind)).toContain('UNSUPPORTED_QUANTITY');
  });

  it('rejects a citation that resolves to nothing', () => {
    const verdict = evaluateGrounding({
      sections: {
        ...GROUNDED,
        supportingEvidence: [
          'Cardiology consultation confirming stable ejection fraction',
          'Nephrology clearance letter on file',
        ],
      },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    expect(verdict.grounded).toBe(false);
    expect(verdict.citationCoverage).toBe(0);
    expect(verdict.reason).toMatch(/citations resolve/);
  });

  it('refuses a narrative that cites nothing at all', () => {
    const verdict = evaluateGrounding({
      sections: { ...GROUNDED, supportingEvidence: [] },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    expect(verdict.grounded).toBe(false);
    expect(verdict.reason).toMatch(/cites no supporting evidence/);
  });

  it('does not let one real citation carry several fabricated ones', () => {
    const verdict = evaluateGrounding({
      sections: {
        ...GROUNDED,
        supportingEvidence: [
          'MRI report confirming meniscal tear',
          'Genetic panel result',
          'Pulmonary function testing',
          'Prior spinal fusion operative note',
        ],
      },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    expect(verdict.grounded).toBe(false);
    expect(verdict.citationCoverage).toBeLessThan(MIN_CITATION_COVERAGE);
  });

  it('reports offsets that resolve inside the inspected text', () => {
    const verdict = evaluateGrounding({
      sections: {
        ...GROUNDED,
        indication: 'Chronic osteoarthritis M17.11 with meniscal tear',
      },
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221'],
    });
    for (const v of verdict.violations) {
      expect(verdict.inspectedText.slice(v.start, v.end)).toBe(v.text);
    }
  });
});

describe('evaluateGrounding — fails closed', () => {
  it('grounds nothing when no evidence was supplied', () => {
    // An empty evidence set must not read as "nothing to contradict".
    const verdict = evaluateGrounding({ sections: GROUNDED, sources: [] });
    expect(verdict.grounded).toBe(false);
  });

  it('treats the order codes as groundable without a source mentioning them', () => {
    const verdict = evaluateGrounding({
      sections: GROUNDED,
      sources: SOURCES,
      allowedCodes: ['29881', 'M23.221', 'S83.241'],
    });
    expect(verdict.violations.filter((v) => v.kind === 'UNKNOWN_CODE')).toHaveLength(0);
  });
});
