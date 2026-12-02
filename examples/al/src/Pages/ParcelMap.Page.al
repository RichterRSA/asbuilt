page 71012 "Parcel Map"
{
    PageType = CardPart;
    SourceTable = Parcel;

    layout
    {
        area(Content)
        {
            usercontrol(Map; "Parcel Map")
            {
                ApplicationArea = All;

                trigger MapReady()
                begin
                    CurrPage.Map.ShowParcels(Pins);
                end;

                trigger ParcelPicked(ParcelNo: Code[20])
                begin
                    Rec.Get(ParcelNo);
                end;
            }
        }
    }

    var
        Pins: JsonArray;
}
