-- Strategy optimisation runs are kept with the other simulations.
ALTER TYPE "SimulationKind" ADD VALUE IF NOT EXISTS 'OPTIMISE';
