"""Draw the signal-layer traces for the dock's host transmit lane 2 from IPC-2581."""
from xml.etree import ElementTree


def draw_lane(xml, output):
    root = ElementTree.parse(xml).getroot()
    for node in root.iter():
        node.tag = node.tag.split("}")[-1]
    layers = {layer.get("layerRef"): layer for layer in root.findall(".//LayerFeature")}
    colors = {"HOST_TX2_P": "#137767", "HOST_TX2_N": "#b14b39"}
    vias = {net: [(float(h.get("x")), -float(h.get("y")))
                  for layer in layers.values() for group in layer.findall(f"Set[@net='{net}']")
                  for h in group.findall("Hole[@platingStatus='VIA']")] for net in colors}
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" width="1050" height="475" viewBox="0 0 1050 475">',
             '<title>dock host transmit lane 2, exported copper by signal layer</title>',
             '<rect width="1050" height="475" fill="#f3f6f3"/>',
             '<g font-family="sans-serif" fill="#203d38">',
             '<text x="32" y="39" font-size="25">dock · host transmit lane 2</text>',
             '<text x="33" y="67" font-size="16">physical route from the OCuLink port to the external slot, separated by copper layer</text>']
    for index, layer in enumerate(("F.Cu", "In2.Cu", "In5.Cu", "B.Cu")):
        left = 32 + 248 * index
        parts.extend([f'<rect x="{left}" y="86" width="231" height="325" rx="4" fill="white" stroke="#ccd7d1"/>',
                      f'<text x="{left+12}" y="110" font-size="16">{layer}</text>'])
        def xy(x, y):
            return left + 20 + (x-25)*5.2, 119 + y*5.2
        for net, color in colors.items():
            for group in layers[layer].findall(f"Set[@net='{net}']"):
                for line in group.findall("Features/UserSpecial/Line"):
                    x1,y1 = xy(float(line.get("startX")), -float(line.get("startY")))
                    x2,y2 = xy(float(line.get("endX")), -float(line.get("endY")))
                    parts.append(f'<path d="M{x1:.2f} {y1:.2f}L{x2:.2f} {y2:.2f}" fill="none" stroke="{color}" stroke-width="1.6" stroke-linecap="round"/>')
            for x,y in vias[net]:
                px,py = xy(x,y)
                parts.append(f'<circle cx="{px:.2f}" cy="{py:.2f}" r="1.8" fill="white" stroke="{color}" stroke-width="1"/>')
    parts.extend(['<text x="32" y="447" font-size="16" fill="#137767">P · positive</text>',
                  '<text x="163" y="447" font-size="16" fill="#b14b39">N · negative</text>',
                  '<text x="312" y="447" font-size="16">circles mark through vias · OCuLink at the top, slot at the bottom</text>',
                  '</g></svg>'])
    output.write_text("\n".join(parts) + "\n")
