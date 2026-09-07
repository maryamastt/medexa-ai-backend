import { IsIn, IsNotEmpty, IsString } from 'class-validator';
import { PATIENT_DECISION_VALUES } from '../service-orders.constants';

export class PatientNotificationDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(PATIENT_DECISION_VALUES)
  decision!: (typeof PATIENT_DECISION_VALUES)[number];
}
