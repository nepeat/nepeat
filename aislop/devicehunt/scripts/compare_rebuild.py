"""Compare a clean offline rebuild with a chosen read-only reference catalog."""
import argparse
import json
from pathlib import Path

from devicehunt.acceptance import compare


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rebuilt')
    parser.add_argument('--database', default='data/devices.sqlite', help='Reference catalog (read-only)')
    parser.add_argument('--output-prefix', default='rebuild', help='Audit filenames under data/exports')
    args = parser.parse_args(argv)
    if not args.output_prefix or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
                                     for c in args.output_prefix):
        parser.error('Output prefix must contain only letters, digits, hyphens or underscores')
    result, baseline = compare(args.database, args.rebuilt, inventory='validation/owned-hardware.json')
    # No success artifact is written until all table, integrity and baseline gates pass.
    out = Path('data/exports')
    (out / (args.output_prefix + '-comparison.json')).write_text(json.dumps(result, indent=2) + '\n')
    audit = {'database': str(Path(args.rebuilt).resolve()),
             'reference_database': str(Path(args.database).resolve()),
             'matches_reference_baseline': True, 'summary': baseline['summary']}
    (out / (args.output_prefix + '-validation.json')).write_text(json.dumps(audit, indent=2) + '\n')
    print('All', len(result), 'tables/indexes and baseline results match.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
