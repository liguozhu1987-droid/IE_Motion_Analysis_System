import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 't_cycle_template_element' })
export class CycleTemplateElement {
  @PrimaryColumn({ length: 36 }) template_element_id: string;
  @Column({ length: 36 }) cycle_template_id: string;
  @Column({ length: 36, nullable: true }) cycle_action_key: string | null;
  @Column({ type: 'int' }) step_no: number;
  @Column({ type: 'int', default: 0 }) offset_ms: number;
  @Column({ type: 'decimal', precision: 10, scale: 2 }) dur_s: number;
  @Column({ length: 4 }) hand: string;
  @Column({ length: 16 }) type: string;
  @Column({ length: 120 }) desc: string;
  @Column({ length: 8 }) va_class: string;
  @Column({ type: 'decimal', precision: 4, scale: 2, default: 1.0 }) rating: number;
  @Column({ type: 'decimal', precision: 4, scale: 2, default: 0.15 }) allowance: number;
}
