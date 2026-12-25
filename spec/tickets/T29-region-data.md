# T29 Self-hosted map region (F20)
- Change the tile and geocoder data from Andorra to one US state: update `tileUrls` and `dbUrl`, resize the volumes, and delete the old Valhalla and Photon volumes (they only download when empty). Leave the server volume alone.
- If the Valhalla build runs out of memory on the cluster, build the tiles on a larger machine and copy them in.
- The smallest US Photon data checked is the whole country; consider an external geocoder with Photon disabled.
