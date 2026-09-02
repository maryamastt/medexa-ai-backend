-- WP-27/30: allow DDC activity code system alongside CPT and DHA.
ALTER TYPE "ActivityCodeSystem" ADD VALUE IF NOT EXISTS 'DDC';

