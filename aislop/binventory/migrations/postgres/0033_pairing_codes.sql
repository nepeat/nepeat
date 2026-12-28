INSERT INTO attributes (name, name_key, type) VALUES
  ('Matter code', 'matter code', 'text'),
  ('Zigbee install code', 'zigbee install code', 'text'),
  ('Z-Wave DSK', 'z-wave dsk', 'text')
ON CONFLICT (name_key) DO UPDATE SET name = excluded.name WHERE attributes.type = 'text';
