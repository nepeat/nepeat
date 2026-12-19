"""Frame clock shared by the rig and exported skin checks. Distances in mm."""

# Front entry 5544d4e4, native 29.99 Hz. The far pair is partially occluded.
PERIOD = 27
STRIDE = 334
# frame of touchdown relative to RF, duration of support
BEATS = {'fore.R': (0, 17), 'hind.L': (8, 17), 'fore.L': (13, 17), 'hind.R': (22, 18)}
