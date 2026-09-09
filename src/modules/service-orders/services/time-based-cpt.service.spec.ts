import { BadRequestException } from '@nestjs/common';
import { TimeBasedCptService } from './time-based-cpt.service';

describe('TimeBasedCptService (WP-172 DOD)', () => {
  const service = new TimeBasedCptService();

  it('uses dict_cpt.is_time_based as the sole runtime source of truth', () => {
    const resolved = service.resolve({
      code: '97110',
      description: 'Therapeutic exercises',
      groupName: null,
      active: true,
      isTimeBased: true,
      timeMinimumMinutes: 13,
      timeUnitMinutes: 15,
    });
    expect(resolved.isTimeBased).toBe(true);
    expect(resolved.timeMinimumMinutes).toBe(13);
    expect(resolved.timeUnitMinutes).toBe(15);
  });

  it('does not infer time-based behavior for unconfigured CPT rows', () => {
    const resolved = service.resolve({
      code: '99213',
      description: 'Office visit',
      groupName: null,
      active: true,
      isTimeBased: false,
      timeMinimumMinutes: null,
      timeUnitMinutes: null,
    });
    expect(resolved.isTimeBased).toBe(false);
  });

  it('fails safe when is_time_based is true but metadata is incomplete', () => {
    expect(() =>
      service.resolve({
        code: '97110',
        description: 'Therapeutic exercises',
        groupName: null,
        active: true,
        isTimeBased: true,
        timeMinimumMinutes: null,
        timeUnitMinutes: 15,
      }),
    ).toThrow(BadRequestException);
  });
});
