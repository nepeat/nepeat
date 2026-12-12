// units mm. host origin is the lower left of the aisle-facing drive face.
// printable parts: host, gauge, dock, lid, usb_plate, card_support. views: assembly, host_fit.
part = "assembly";
drive_width = 69.85;
drive_depth = 100.0;
drive_height = 15;
port_x = 35;
board_top = 2.22;          // fit target; rear blade datum requires a physical comparison
jack_projection = -0.38;   // 1.89 board edge minus 1.51 mouth overhang; recessed
bezel_above_board = -1.22;
rear_step = 80;
rear_thickness = 0.82;
host_outline = [[5.8,1.89],[64.05,1.89],[64.05,100],[51.795,100],[51.795,92.3],
                [46.545,92.3],[46.545,94.6],[13.715,94.6],[13.715,92.3],
                [8.455,92.3],[8.455,100],[3.2,100],[3.2,91.1],[5.8,88.5]];
// SFF-8611 external plug, Figure 5-5 / Table 5-5. Parked latch and jacket are study geometry.
plug_width = 17; shell_height = 7.50; shell_length = 25;
snout_width = 12.73; snout_height = 2.72; snout_length = 5.95;
shell_bottom = -2.60; shell_top = shell_bottom + shell_height;
snout_z = board_top + 2.19; // Amphenol jack mating axis
plug_projection = shell_length + 7.75;
straight_boot = 15; bend_radius = 45; jacket_width = 12; jacket_height = 2;
door_margin = 10;
jack_opening = [19,12.5];
clear_depth = jack_projection + plug_projection + straight_boot + bend_radius + jacket_width/2 + door_margin;
host_holes = [[9.5,18],[60.35,18],[9.5,70],[60.35,70]];
dock_holes = [[6,6],[134,6],[6,104],[134,104]];
dock_length = 315;
dock_width = 232;
dock_height = 145;
wall = 2;
dock_origin = [4,1.89,7];
card_length = 245;
card_height = 112;
card_thickness = 41;
$fn = 40;
eps = 0.02;
module box(p,s) {translate(p) cube(s);}
module drill_z(x,y,z,d,h) {translate([x,y,z]) cylinder(d=d,h=h);}
module drill_x(x,y,z,d,h) {translate([x,y,z]) rotate([0,90,0]) cylinder(d=d,h=h);}
module drill_y(x,y,z,d,h) {translate([x,y,z]) rotate([-90,0,0]) cylinder(d=d,h=h);}
// PCB coordinates increase right and down in KiCad's F.Cu view. With the front
// at Y=0 and +Z up, X must reverse to mount a component-side-up physical board.
module mounted(span) { translate([span,0,0]) mirror([1,0,0]) children(); }
module host(){
    difference(){
        union(){
            // open U-frame; carrier side screws engage M3 tapped side rails.
            for(x=[0,drive_width-5.2]) box([x,0,0],[5.2,drive_depth,drive_height]);
            for(y=[drive_depth-14,drive_depth-90.6]) {
                box([0,y-4,0],[5.7,8,6]);
                box([drive_width-5.7,y-4,0],[5.7,8,6]);
            }
            box([0,0,0],[drive_width,1.2,drive_height]);
            for(y=[16,68]) for(x=[4.9,drive_width-13.5])
                box([x,y,0],[8.6,4,board_top-1.60]);
            for(p=host_holes) drill_z(p[0],p[1],0,6,board_top-1.60);
        }
        // Relieve the inner rear rail around the offset PCB wing and plug.
        box([2.85,88.1,board_top-rear_thickness-0.25],[3,12,6.5]);
        // aperture through thin metal face; confirm z to cage on a sample.
        box([port_x-jack_opening[0]/2,-eps,board_top+bezel_above_board],
            [jack_opening[0],1.2+2*eps,jack_opening[1]]);
        for(y=[drive_depth-14,drive_depth-90.60]){
            for(x=[4.07,drive_width-4.07]) drill_z(x,y,-eps,2.5,4.1);
            drill_x(-eps,y,3,2.5,3.7);
            drill_x(drive_width-3.7,y,3,2.5,3.8);
        }
        for(p=host_holes) drill_z(p[0],p[1],-eps,2.2,2);
    }
}
// Local coordinates: snout axis at zero, cage mouth at Y=0, cable toward -Y.
module plug_snout(){
    difference(){
        box([-snout_width/2,-eps,-snout_height/2],[snout_width,snout_length+eps,snout_height]);
        box([-snout_width/2+.23,-.1,-snout_height/2+.22],[snout_width-.46,snout_length+.2,snout_height-.44]);
    }
}
module plug_shell(){
    hull(){
        box([-7.7,-.2,shell_bottom+.3],[15.4,.2,shell_height-.6]);
        box([-plug_width/2,-4,shell_bottom],[plug_width,.2,shell_height]);
        box([-plug_width/2,-shell_length,shell_bottom],[plug_width,.2,shell_height]);
    }
}
module plug_boot(){
    hull(){
        box([-7.9,-shell_length-.1,-2.2],[15.8,.25,6.3]);
        box([-jacket_width/2,-plug_projection,-jacket_height/2],[jacket_width,.2,jacket_height]);
    }
}
module plug_tab(){
    // 1.20 mm parked latch allowance. Confirm latch excursion on the purchased assembly.
    hull(){
        box([-3.3,-3,shell_top-.1],[6.6,.3,.5]);
        box([-4,-18.5,shell_top+.6],[8,1,.6]);
        box([-4,-21,shell_top+.3],[8,1,.6]);
    }
}
module cable_jacket(){
    outer=bend_radius+jacket_width/2; inner=bend_radius-jacket_width/2;
    sy=-plug_projection-straight_boot;
    box([-jacket_width/2,sy,-jacket_height/2],[jacket_width,straight_boot+.02,jacket_height]);
    translate([bend_radius,sy,-jacket_height/2]) linear_extrude(jacket_height)
        polygon(concat([for(a=[0:3:90]) [-outer*cos(a),-outer*sin(a)]],
                       [for(a=[90:-3:0]) [-inner*cos(a),-inner*sin(a)]]));
}
module cable_end(){
    color("silver") plug_snout();
    color("dimgray") plug_shell();
    color("dimgray") plug_boot();
    color("silver") plug_tab();
}
module cable_path(){
    translate([port_x,-jack_projection,snout_z]){
        cable_end();
        color("dimgray") cable_jacket();
    }
}
module gauge(){
    // 25-mm service tab centered on jack and full door-depth witness.
    // No metal contacts at the blind mate; use outside an energized bay.
    union(){
        box([port_x-12.5,-clear_depth,0],[25,clear_depth,1.6]);
        box([port_x-12.5,-1.5,0],[25,1.5,drive_height]);
        box([port_x-12.5,-clear_depth,0],[25,2,drive_height]);
        // Keep the gauge outside the flat drive face. The mated snout is internal.
        intersection(){
            cable_path();
            box([-drive_width,-clear_depth,-drive_height],[drive_width*3,clear_depth,drive_height*3]);
        }
    }
}
module host_pcb(){
    difference(){
        translate([0,0,board_top-1.6]) linear_extrude(height=1.6) polygon(host_outline);
        box([0,rear_step,board_top-1.6-eps],[drive_width,drive_depth-rear_step+eps,1.6-rear_thickness+eps]);
        for(p=host_holes) drill_z(p[0],p[1],board_top-1.6-eps,3.2,1.6+2*eps);
    }
}
module host_preview(){
    color("silver") host();
    color("darkgreen") host_pcb();
    color("silver") difference(){
        box([port_x-6.725,-jack_projection,board_top],[13.45,9.22,3.92]);
        box([port_x-6.425,-jack_projection-.02,snout_z-1.415],[12.85,6.2,2.83]);
    }
    color("gold") box([4.82,88.4,board_top],[50.61,12,5.05]); // proxy only; use connector datums
    cable_path();
    // translucent pull-tab/finger and closed-door witness volumes
    %box([port_x-12.5,-jack_projection-plug_projection-6,0],[25,jack_projection+plug_projection+6,24]);
    %box([-4,-clear_depth-2,0],[drive_width+8,2,28]);
}
module dock(){
    difference(){
        union(){
            difference(){
                cube([dock_length,dock_width,dock_height]);
                box([wall,wall,wall],[dock_length-2*wall,dock_width-2*wall,dock_height]);
            }
            for(p=dock_holes) drill_z(dock_origin[0]+p[0],dock_origin[1]+p[1],wall-eps,7,dock_origin[2]-wall+eps);
            for(x=[7,dock_length-7]) for(y=[7,dock_width-7])
                box([x-6,y-6,dock_height-8],[12,12,8]);
            // Support a standard removable two-slot bracket frame at the card I/O end.
            for(y=[25,78]) box([1,y,9],[6,5,123]);
        }
        for(p=dock_holes) drill_z(dock_origin[0]+p[0],dock_origin[1]+p[1],1,2.5,7);
        for(x=[7,dock_length-7]) for(y=[7,dock_width-7])
            drill_z(x,y,dock_height-7,2.5,8);
        // I/O end: screw-on steel donor bracket frame and open card face.
        box([-eps,30,12],[wall+2*eps,48,118]);
        for(y=[27.5,80]) for(z=[16,124]) drill_x(-eps,y,z,2.8,8);
        // OCuLink and 4-pin disk input face the operator on the long side.
        // Back-relieve the 2 mm wall to a 1.2 mm bezel at the EMI fingers.
        box([dock_origin[0]+32-11,1.2,4],[22,wall-1.2+eps,22]);
        box([dock_origin[0]+32-jack_opening[0]/2,-eps,dock_origin[2]+1.6+bezel_above_board],[jack_opening[0],wall+2*eps,jack_opening[1]]);
        box([dock_origin[0]+85,-eps,7],[26,wall+2*eps,12]);
        // Removable USB locking plate directly in front of the EVM's J4.
        box([155,dock_width-wall-eps,7],[44,wall+2*eps,28]);
        for(x=[151,203]) for(z=[10,32]) drill_y(x,dock_width-wall-eps,z,3.2,wall+2*eps);
        // 80 mm exhaust fan at the card tail.
        drill_x(dock_length-wall-eps,52,66,76,wall+2*eps);
        for(y=[16.25,87.75]) for(z=[30.25,101.75])
            drill_x(dock_length-wall-eps,y,z,4.3,wall+2*eps);
        for(x=[160:15:250]) for(y=[46,58]) drill_z(x,y,-eps,3.2,wall+2*eps);
        for(x=[18,126,150,265]) for(y=[124,220]) drill_z(x,y,-eps,3.2,wall+2*eps);
        for(y=[90:8:214]) box([-eps,y,18],[wall+2*eps,4,95]);
        // intake slots upstream of the card, then flow along it into the tail fan
        for(z=[26:8:114]) box([-eps,7,z],[wall+2*eps,15,4]);
    }
}
// Removable 2 mm metal plate; tap the two small pilots M2 x 0.4.
module usb_plate(){
    difference(){
        cube([58,2,34]);
        box([29-4.8,-eps,17-2.1],[9.6,2+2*eps,4.2]);
        for(x=[29-7.5,29+7.5]) drill_y(x,-eps,17,1.6,2+2*eps);
        for(x=[3,55]) for(z=[6,28]) drill_y(x,-eps,z,3.2,2+2*eps);
    }
}
module card_support(){
    difference(){
        union(){
            cube([18,20,3]);
            box([0,8,2.5],[18,4,17]);
            box([0,8,16],[18,10,3]);
        }
        for(y=[4,16]) drill_z(9,y,-eps,3.2,3+2*eps);
    }
}
module lid(){
    difference(){
        cube([dock_length,dock_width,wall]);
        for(x=[7,dock_length-7]) for(y=[7,dock_width-7])
            drill_z(x,y,-eps,3.2,wall+2*eps);
    }
}
module dock_preview(){
    color("gainsboro") dock();
    color("silver") translate([148,dock_width,4]) usb_plate();
    color("steelblue") translate([226,42,wall]) card_support();
    color("darkgreen") translate(dock_origin) cube([140,110,1.6]);
    color("dimgray") box([24,45,8.6],[89,8.8,11]);
    %box([3,50,19],[card_length,card_thickness,card_height]);
    // EVM and chassis converter keepouts include space for plugs and terminals.
    %box([145,dock_width-105,8],[126,102,40]);
    %box([12,122,5],[122,100,70]); // chassis converter and terminal access
}
echo("front-face to door target, mm",clear_depth);
assert(board_top+bezel_above_board+jack_opening[1] < drive_height);
assert(card_length+32 < dock_length);
if(part=="host") mounted(drive_width) host();
else if(part=="host_fit") mounted(drive_width) host_preview();
else if(part=="cable") mounted(drive_width) cable_path();
else if(part=="gauge") mounted(drive_width) gauge();
else if(part=="dock") mounted(dock_length) dock();
else if(part=="lid") lid();
else if(part=="usb_plate") usb_plate();
else if(part=="card_support") card_support();
else {mounted(drive_width) host_preview(); translate([100,10,0]) mounted(dock_length) dock_preview();}

